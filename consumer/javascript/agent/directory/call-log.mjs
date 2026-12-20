// A directory owns these labels. They are observations only and never enter
// the directory's permit lookup or the participants' application arguments.
import { createSessionLog } from "@leselang/bridge";

const levels = ["debug", "info", "warn", "error"];
const batchLimit = 256;

export function createCallLog({ sink, minLevel = "info" }) {
  const minimum = levels.indexOf(minLevel);
  if (minimum < 0 || typeof sink !== "function") throw new Error("invalid_call_log");
  const identities = new WeakMap();
  const contexts = new WeakMap();
  let sequence = 0, dropped = 0;
  let pending = [];

  function emit(level, event, fields) {
    if (levels.indexOf(level) < minimum) return;
    if (pending.length === batchLimit) { dropped++; return; }
    if (pending.length === 0) queueMicrotask(flush);
    pending.push(Object.freeze({ schema_version: 1, kind: "lese_call", sequence: ++sequence, level, event, ...fields }));
  }
  // Deliver outside the grant check / dispatch critical section. Detaching
  // the batch first also isolates any later calls made by the subscriber.
  function flush() {
    const batch = pending;
    pending = [];
    if (dropped) {
      batch[batchLimit - 1] = Object.freeze({ schema_version: 1, kind: "lese_call", sequence,
        level: "error", event: "trace_truncated", dropped: dropped + 1 });
      dropped = 0;
    }
    for (const row of batch) {
      try {
        const result = sink(row);
        if (result && typeof result.then === "function") void Promise.resolve(result).catch(() => {});
      } catch { /* Observers cannot change delivery. */ }
    }
  }

  function target(agent, ref, task) {
    // The directory passes only the canonical current object reference.
    if (ref && !contexts.has(ref)) contexts.set(ref, crypto.randomUUID());
    return { caller_instance: identities.get(agent),
      ...(ref && { host: ref.host, callee_instance: ref.instance, context_id: contexts.get(ref) }),
      ...(task && { task }) };
  }
  function grant(recipient, ref, task, signal) {
    const grant_id = crypto.randomUUID();
    const fields = { ...target(recipient, ref, task), grant_id };
    emit("info", "grant_issued", fields);
    signal.addEventListener("abort", () => {
      emit("info", "grant_retired", { ...fields, reason: signal.reason });
    }, { once: true });
    return grant_id;
  }
  function denied(agent, entry, task) {
    const declared = entry?.tasks.find(item => item.id === task);
    emit("warn", "approval_denied", target(agent, entry?.reference, declared?.id));
  }
  async function workflow(agent, run) {
    const call_id = crypto.randomUUID();
    const fields = { ...target(agent), trace_id: call_id, call_id };
    emit("info", "workflow_started", fields);
    let outcome;
    try {
      outcome = await run(fields);
      return outcome;
    } finally {
      const status = own(outcome, "status");
      const known = ["verified", "rejected", "failed", "cancelled"].includes(status);
      const level = status === "verified" ? "info" : !known || status === "failed" ? "error" : "warn";
      emit(level, "workflow_finished", { ...fields, status: known ? status : "unconfirmed",
        possible_partial_effects: own(outcome, "possiblePartialEffects") !== false });
    }
  }
  function call(agent, parent, ref, task) {
    const call_id = crypto.randomUUID();
    const fields = { ...target(agent, ref, task), trace_id: parent?.trace_id ?? call_id, call_id,
      ...(parent && { parent_call_id: parent.call_id }) };
    emit("debug", "call_requested", fields);
    let listening = false;
    return {
      context: fields,
      reject(reason) { emit("warn", "call_rejected", { ...fields, reason, possible_partial_effects: false }); },
      authorize(id) {
        fields.grant_id = id;
        emit("debug", "call_authorized", fields);
      },
      dispatch() {
        emit("info", "call_dispatched", fields);
        listening = true;
        return createSessionLog({ sessionId: call_id, minLevel, sink(runtime) {
          if (listening) emit(runtime.level, "runtime", { ...fields, runtime });
        } });
      },
      cancel(reason) {
        listening = false;
        emit("warn", "delivery_cancelled", { ...fields, reason, possible_partial_effects: true });
      },
      settle(aborted, outcome) {
        listening = false;
        if (aborted) {
          const event = outcome === undefined ? "ended_without_reply" : "late_reply_discarded";
          return emit("warn", event, fields);
        }
        if (own(outcome, "status") === "verified") emit("info", "call_verified", fields);
        else emit("error", "call_unconfirmed", { ...fields, possible_partial_effects: true });
      },
    };
  }
  return { register: (agent, instance) => identities.set(agent, instance ?? crypto.randomUUID()), grant, denied, workflow, call };
}

// Only read data properties. A diagnostic path must not execute an accessor.
function own(value, name) {
  if (value == null) return;
  try { return Object.getOwnPropertyDescriptor(value, name)?.value; }
  catch { /* Unavailable metadata. */ }
}
