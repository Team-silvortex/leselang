import { readObjectReference } from "@leselang/bridge";
import { identifier, record } from "../directory/records.mjs";

// Data only. This prototype accepts decoded records from the paired transport.
export function readDelegation(value) {
  try {
    const { profile, schema_version, caller, authority, submit_task, recovery } = record(value,
      ["profile", "schema_version", "caller", "authority", "submit_task", "recovery"]);
    const { reader, mode, task } = record(recovery, ["reader", "mode", "task"]);
    if (profile !== "lese.delegation" || schema_version !== 1 || mode !== "query_only" ||
        ![caller, reader, submit_task, task].every(identifier) || submit_task === task ||
        typeof authority !== "object") throw new Error();
    const ref = readObjectReference(authority);
    if (new Set([caller, ref.instance, reader]).size !== 3) throw new Error();
    return Object.freeze({ profile, schema_version, caller, authority: ref, submit_task,
      recovery: Object.freeze({ reader, mode, task }) });
  } catch { throw new Error("invalid_delegation"); }
}

export function sameReference(a, b) {
  return a.host === b.host && a.instance === b.instance && a.object === b.object &&
    a.visit === b.visit && a.revision === b.revision;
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
    if (!member.agent.discover({ instance }, 1).entries.length) throw new Error("participant_missing");
  }
  const matches = (id, effect) => entry.tasks.some(task => task.id === id && task.effect === effect);
  if (!matches(submit_task, "write") || !matches(recovery.task, "read")) throw new Error("invalid_delegation");
  return Object.freeze({ ...contract, authority: entry.reference });
}
