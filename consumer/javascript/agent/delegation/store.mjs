// Optional application storage. Only the owner opens a path in its private
// directory. All business changes here are local to one SQLite transaction.
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { argumentText, identifier } from "../directory/records.mjs";

const applicationId = 0x4c534a31; // LSJ1
const intent = record => (record.origin ?? record).authority.object;
const proof = record => (record?.origin ?? record)?.recovery.proof;
// A publication is current state, independent of any one request's history.
const publicationTable = `
  CREATE TABLE IF NOT EXISTS active_documents (
    environment TEXT NOT NULL, target TEXT NOT NULL, edition TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0), PRIMARY KEY (environment, target)
  ) STRICT`;
const activeColumns = "a.environment, a.target, a.edition, CAST(a.revision AS TEXT) AS revision";
const evidenceQuery = withGoal => `
  SELECT d.contract, j.receipt, j.status, j.result, doc.receipt AS applied, doc.value
  ${withGoal ? ", " + activeColumns : ""}
  FROM delegations d
  LEFT JOIN jobs j ON j.intent = d.intent
  LEFT JOIN documents doc ON doc.intent = d.intent
  ${withGoal ? "LEFT JOIN active_documents a ON a.environment = ? AND a.target = ?" : ""}
  WHERE d.intent = ?`;

// Reveal the predicate result, never the other writer's identity, input or receipt.
function observedGoal(goal, row) {
  if (!row || row.revision === null) return { ...goal, state: "unknown", revision: null };
  const { environment, target, edition, revision } = row;
  if (environment !== goal.environment || target !== goal.target ||
      !identifier(edition) || !/^[1-9][0-9]{0,18}$/.test(revision)) throw new Error("invalid_goal");
  return { ...goal, state: edition === goal.postcondition ? "met" : "not_met", revision };
}

function create(path) {
  // Never treat a restart or an existing database as a new submission host.
  let db;
  try {
    closeSync(openSync(path, "wx", 0o600));
    db = new DatabaseSync(path);
    db.exec(`
      PRAGMA synchronous = FULL;
      PRAGMA application_id = ${applicationId};
      PRAGMA user_version = 1;
      CREATE TABLE delegations (
        intent TEXT PRIMARY KEY, contract TEXT NOT NULL
      ) STRICT;
      CREATE TABLE jobs (
        intent TEXT PRIMARY KEY REFERENCES delegations,
        receipt TEXT UNIQUE NOT NULL, status TEXT NOT NULL, result TEXT
      ) STRICT;
      CREATE TABLE documents (
        intent TEXT PRIMARY KEY REFERENCES jobs, receipt TEXT UNIQUE NOT NULL, value TEXT NOT NULL
      ) STRICT;
    `);
    return db;
  } catch (error) {
    db?.close();
    throw new Error(error.code === "EEXIST" ? "job_store_exists" : "job_store_unavailable");
  }
}

export function openJobStore(path, mode) {
  if (mode !== "create" && mode !== "recover") throw new Error("invalid_job_store");
  const recovery = mode === "recover";
  let db;
  try {
    db = recovery ? new DatabaseSync(path, { readOnly: true }) : create(path);
    if (db.prepare("PRAGMA application_id").get().application_id !== applicationId ||
        db.prepare("PRAGMA user_version").get().user_version !== 1) throw new Error();
    const reader = openReader(db, recovery);
    return recovery ? reader : Object.assign(reader, openWriter(db));
  } catch (error) {
    db?.close();
    if (!recovery) throw error;
    if (error.errcode === 5 || error.errcode === 6) throw new Error("job_store_busy");
    throw new Error(db ? "incompatible_job_store" : "job_store_unavailable");
  }
}

function openReader(db, recovery) {
  // Resolve all columns before discovery and reuse the same read statements.
  const evidence = db.prepare(evidenceQuery(false));
  let active, combined;
  const binding = db.prepare("SELECT contract FROM delegations WHERE intent = ?");
  const lookup = db.prepare("SELECT receipt FROM jobs WHERE intent = ?");
  const observe = db.prepare("SELECT receipt, status, result FROM jobs WHERE receipt = ?");
  const size = db.prepare("SELECT count(*) AS count FROM jobs");
  return {
    recovery,
    intents() {
      return db.prepare("SELECT intent FROM delegations ORDER BY intent LIMIT 65").all().map(row => row.intent);
    },
    matches(origin) {
      try {
        const stored = binding.get(intent(origin));
        if (proof(origin)?.goal) combined ??= db.prepare(evidenceQuery(true));
        return stored?.contract === JSON.stringify(origin);
      } catch { return false; }
    },
    goal(origin) {
      const { goal } = proof(origin);
      active ??= db.prepare(`SELECT ${activeColumns} FROM active_documents a WHERE environment=? AND target=?`);
      return observedGoal(goal, active.get(goal.environment, goal.target));
    },
    // Check the domain write independently of the worker report. A single
    // statement observes the binding, receipt and document at one instant.
    confirms(origin, receipt, observation, snapshot) {
      const goal = proof(origin)?.goal;
      let row;
      try {
        if (snapshot) {
          combined ??= db.prepare(evidenceQuery(true));
          row = combined.get(goal.environment, goal.target, intent(origin));
          if (JSON.stringify(snapshot) !== JSON.stringify(observedGoal(goal, row))) return false;
        } else row = evidence.get(intent(origin));
      }
      catch { return false; }
      if (!row || row.contract !== JSON.stringify(origin) || row.receipt !== receipt) return false;
      if (receipt === null) return row.applied === null;
      if (!identifier(receipt)) return false;
      if (row.status === "failed") {
        if (row.applied !== null || row.result !== null) return false;
      } else if (row.status !== "succeeded" || row.applied !== receipt || !row.value ||
          !argumentText(row.value) || (goal && row.value !== goal.postcondition) ||
          row.result !== "validated-" + row.value) return false;
      return !observation || (observation.receipt === receipt && observation.status === row.status &&
        observation.result === row.result);
    },
    get size() { return size.get().count; },
    lookup(key) { return lookup.get(key)?.receipt ?? null; },
    observe(receipt) { return observe.get(receipt) ?? null; },
    close() { db.close(); },
  };
}

function openWriter(db) {
  return {
    record(contract) {
      // A new launcher has no previous process table. Keep the writer's
      // SQLite lock from the reservation through close or process death.
      if (contract.profile === "lese.restart" &&
          db.prepare("PRAGMA locking_mode = EXCLUSIVE").get().locking_mode !== "exclusive")
        throw new Error("job_store_unavailable");
      if (proof(contract)?.goal) db.exec(publicationTable);
      db.prepare("INSERT INTO delegations VALUES (?, ?)").run(intent(contract), JSON.stringify(contract));
    },
    submit(key, value, record) {
      // This application's small validation job rejects an empty document.
      const receipt = randomUUID(), status = value ? "succeeded" : "failed";
      const result = value ? "validated-" + value : null;
      if (!argumentText(JSON.stringify({ receipt, status, result }))) throw new Error("invalid_completion");
      db.exec("BEGIN IMMEDIATE");
      try {
        const rule = proof(record);
        if (rule && db.prepare("SELECT contract FROM delegations WHERE intent = ?").get(key)?.contract
            !== JSON.stringify(record)) throw new Error("evidence_mismatch");
        db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?)").run(key, receipt, status, result);
        if (value) db.prepare("INSERT INTO documents VALUES (?, ?, ?)").run(key, receipt, value);
        if (value && rule?.goal) {
          const { environment, target, postcondition } = rule.goal;
          if (postcondition !== value) throw new Error("intent_mismatch");
          db.prepare(`INSERT INTO active_documents VALUES (?, ?, ?, 1)
            ON CONFLICT(environment, target) DO UPDATE SET edition=excluded.edition, revision=revision+1`)
            .run(environment, target, value);
        }
        db.exec("COMMIT");
        return receipt;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
