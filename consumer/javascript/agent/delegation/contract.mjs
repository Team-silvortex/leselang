import { readObjectReference } from "@leselang/bridge";
import { identifier, readPrincipal, record } from "../directory/records.mjs";

function readProof(value) {
  const fields = record(value, ["basis", "goal"]);
  const { basis } = fields;
  if (basis === "per_request" && !Object.hasOwn(fields, "goal")) return Object.freeze({ basis });
  if (basis !== "goal_state" && basis !== "per_request") throw new Error();
  const { target, environment, postcondition } = record(fields.goal, ["target", "environment", "postcondition"]);
  if (![target, environment, postcondition].every(identifier)) throw new Error();
  return Object.freeze({ basis, goal: Object.freeze({ target, environment, postcondition }) });
}

// The authority supplies the independently established request status.
// The current goal says nothing about who caused it.
export function recoveryProof(contract, requestStatus, goal = null) {
  const { basis } = contract.recovery.proof;
  let conclusion = "unresolved";
  if (basis === "goal_state") {
    if (goal?.state === "met") conclusion = "goal_met";
    if (goal?.state === "not_met") conclusion = "goal_not_met";
  } else {
    if (requestStatus === "succeeded") conclusion = "request_succeeded";
    if (requestStatus === "failed") conclusion = "request_failed";
  }
  return { intent: contract.authority.object, basis, conclusion, goal };
}

// Check the paired authority's report against D's own declaration. Only the
// application can establish the underlying business facts.
export function validRecoveryProof(contract, requestStatus, proof) {
  try {
    const { intent, basis, conclusion, goal } = record(proof, ["intent", "basis", "conclusion", "goal"]);
    const expected = contract.recovery.proof;
    if (intent !== contract.authority.object || basis !== expected.basis) return false;
    let actual = null;
    if (expected.goal) {
      actual = record(goal, ["target", "environment", "postcondition", "state", "revision"]);
      if (actual.environment !== expected.goal.environment || actual.target !== expected.goal.target ||
          actual.postcondition !== expected.goal.postcondition) return false;
      if (actual.state === "unknown") {
        if (actual.revision !== null) return false;
      } else if (!["met", "not_met"].includes(actual.state) || !identifier(actual.revision)) return false;
    } else if (goal !== null) return false;
    return conclusion === recoveryProof(contract, requestStatus, actual).conclusion;
  } catch { return false; }
}

// Data only. This prototype accepts decoded records from the paired transport.
export function readDelegation(value) {
  try {
    const { profile, schema_version, caller, authority, submit_task, recovery } = record(value,
      ["profile", "schema_version", "caller", "authority", "submit_task", "recovery"]);
    const fields = record(recovery, ["reader", "mode", "task", "proof"]);
    const { reader, mode, task } = fields;
    if (profile !== "lese.delegation" || schema_version !== (Object.hasOwn(fields, "proof") ? 2 : 1) ||
        mode !== "query_only" ||
        ![caller, reader, submit_task, task].every(identifier) || submit_task === task ||
        typeof authority !== "object") throw new Error();
    const ref = readObjectReference(authority);
    if (new Set([caller, ref.instance, reader]).size !== 3) throw new Error();
    const route = { reader, mode, task };
    if (schema_version === 2) route.proof = readProof(fields.proof);
    return Object.freeze({ profile, schema_version, caller, authority: ref, submit_task,
      recovery: Object.freeze(route) });
  } catch { throw new Error("invalid_delegation"); }
}

// Eligibility for a future pairing. No live grant or mutable job state.
export function readRestart(value) {
  try {
    const { profile, schema_version, origin, reader_subject } = record(value,
      ["profile", "schema_version", "origin", "reader_subject"]);
    const original = readDelegation(origin);
    if (profile !== "lese.restart") throw new Error();
    if (schema_version === 3)
      return Object.freeze({ profile, schema_version, origin: original, reader_subject: readPrincipal(reader_subject) });
    if (schema_version !== original.schema_version || !identifier(reader_subject)) throw new Error();
    return Object.freeze({ profile, schema_version, origin: original, reader_subject });
  } catch { throw new Error("invalid_restart_record"); }
}

export function sameReference(a, b) {
  return a.host === b.host && a.instance === b.instance && a.object === b.object &&
    a.visit === b.visit && a.revision === b.revision;
}

export function sameSubject(actual, expected) {
  if (typeof expected === "string") return actual === expected;
  try {
    const { issuer, subject } = readPrincipal(actual);
    return issuer === expected.issuer && subject === expected.subject;
  } catch { return false; }
}

export function currentEntry(agent, authority) {
  const { instance, object } = authority;
  const [entry] = agent.discover({ instance, object }, 1).entries;
  if (!entry || !sameReference(entry.reference, authority)) throw new Error("stale_reference");
  return entry;
}

// The owner chooses the participants. Admission neither creates a grant nor
// depends on any of their future permissions.
export function checkBinding(member, value) {
  const contract = readDelegation(value);
  const { authority, caller, recovery, submit_task } = contract;
  const entry = currentEntry(member.agent, authority);
  if (member.instance !== authority.instance) throw new Error("stale_reference");
  for (const instance of [caller, recovery.reader]) {
    if (!member.isPaired(instance)) throw new Error("participant_missing");
  }
  const matches = (id, effect) => entry.tasks.some(task => task.id === id && task.effect === effect);
  if (!matches(submit_task, "write") || !matches(recovery.task, "read")) throw new Error("invalid_delegation");
  return Object.freeze({ ...contract, authority: entry.reference });
}
