import { readObjectReference } from "@leselang/bridge";
import { argumentText, identifier } from "../directory/records.mjs";
import { checkBinding, currentEntry, readDelegation, sameReference } from "./contract.mjs";

// The launcher remembers B's acknowledgement against the canonical live
// directory object. No job state, transport, grants or receipt are cached.
const accepted = new WeakMap();
// Only a freshly paired recovery process can inspect its own stored record.
// The original process and its permit table are never consulted on restart.
const recoveryPorts = new WeakMap();
// Removing a directory entry can precede physical shutdown. Keep just the
// launched process identity until its pipes have actually closed.
const running = new Set();
const invalidArguments = Object.freeze({ status: "rejected", error: "invalid_arguments", possiblePartialEffects: false });

function match(member, value, submit) {
  const copy = readDelegation(value);
  const { reference } = currentEntry(member.agent, copy.authority);
  const bound = accepted.get(reference);
  if (!bound || bound.caller !== copy.caller || bound.submit_task !== copy.submit_task ||
      bound.recovery.reader !== copy.recovery.reader || bound.recovery.task !== copy.recovery.task ||
      member.instance !== (submit ? bound.caller : bound.recovery.reader)) throw new Error("delegation_mismatch");
  return bound;
}

// These controls belong to the pairing owner. Only the pinned peer request
// travels on the application pipe. A grant stays in the launcher's closure.
export function delegationControls(host, member, ask, storeMode, exited) {
  if (storeMode) {
    const { instance } = member;
    running.add(instance);
    void exited.then(() => running.delete(instance));
  }
  async function call(type, request, permit) {
    const submit = type === "delegate";
    let lifetime;
    const route = {
      request,
      peerRequest({ contract, input }) {
        const bound = match(member, contract, submit);
        const task = submit ? bound.submit_task : bound.recovery.task;
        lifetime = member.agent.approvalSignal(bound.authority, task, permit);
        return member.agent.invoke(bound.authority, task, submit ? { value: input } : {}, permit);
      },
      // The directory verifies B's reply. The two remaining pipe boundaries
      // still depend on the original grant, even if a fresh grant exists.
      deliver(outcome) {
        if (outcome.status !== "verified" || !lifetime?.aborted) return outcome;
        return { status: "cancelled", error: lifetime.reason, possiblePartialEffects: submit };
      },
    };
    try { return await ask(type, route); }
    catch (error) {
      if (!lifetime) return { status: "rejected", error: "caller_left", possiblePartialEffects: false };
      if (!submit) return { status: "cancelled", error: "caller_left", possiblePartialEffects: false };
      return { status: "unconfirmed", error: error.message, possiblePartialEffects: true };
    }
  }
  if (host === "catalog") return {
    async delegate(value, input, permit) {
      if (!argumentText(input)) return invalidArguments;
      return call("delegate", { contract: readDelegation(value), input }, permit);
    },
  };
  async function remember(contract, origin) {
    const reply = await ask("keep", { request: { contract, origin } });
    if (!reply.handle) throw new Error(reply.error);
    return reply.handle;
  }
  if (host === "editor") return {
    async keepRecovery(value) {
      return remember(match(member, value, false));
    },
    async rebindRecovery(handle, destination) {
      const target = readObjectReference(destination);
      if (!identifier(handle)) throw new Error("not_found");
      const saved = await ask("recall", { request: handle });
      if (!saved.origin) throw new Error("not_found");
      const origin = readDelegation(saved.origin);
      const { reference } = currentEntry(member.agent, target);
      const restore = recoveryPorts.get(reference);
      if (!restore || origin.recovery.reader !== member.instance ||
          reference.host !== origin.authority.host || reference.object !== origin.authority.object)
        throw new Error("evidence_mismatch");
      const previous = saved.contract.authority.instance;
      if (running.has(previous) || member.agent.discover({ instance: previous }, 1).entries.length)
        throw new Error("authority_live");
      const restored = await restore("restore", { request: { origin, reference } });
      if (restored.status !== "bound") throw new Error(restored.error);
      currentEntry(member.agent, reference);
      const contract = readDelegation({ ...origin, authority: reference });
      accepted.set(reference, contract);
      return remember(contract, origin);
    },
    async recover(handle, permit) {
      return identifier(handle) ? call("recover", handle, permit) : invalidArguments;
    },
    async forgetRecovery(handle) {
      return identifier(handle) && ask("forget", { request: handle });
    },
  };
  if (host === "jobs" && storeMode === "recover") {
    const { entries } = member.agent.discover({ instance: member.instance }, 64);
    for (const entry of entries) recoveryPorts.set(entry.reference, ask);
    return {};
  }
  if (host === "jobs") return {
    async bindDelegation(value) {
      const contract = checkBinding(member, value);
      const reply = await ask("bind", { request: contract });
      if (reply.status !== "bound") throw new Error(reply.error);
      accepted.set(contract.authority, contract);
      return contract;
    },
    async finish(reference, status, result) {
      const valid = status === "succeeded" ? argumentText(result) : status === "failed" && result === undefined;
      if (!valid) throw new Error("invalid_completion");
      const reply = await ask("finish", { request: { reference: readObjectReference(reference), status, result } });
      if (reply.error) throw new Error(reply.error);
      return reply;
    },
  };
  return {};
}

// D keeps a copy in its own process before submission. It needs neither A's
// reply nor a callback into the original caller to formulate the later read.
export function delegationReceiver(host, endpoint, send) {
  const saved = new Map();
  return ({ type, id, request }) => {
    function result(outcome) { send({ type: "result", id, outcome }); return true; }
    if (host === "jobs" && type === "bind") return result(endpoint.bind(request));
    if (host === "jobs" && type === "restore") return result(endpoint.restore(request));
    if (host === "jobs" && type === "finish") return result(endpoint.finish(request));
    if (host === "catalog" && type === "delegate") {
      const { contract, input } = request;
      send({ type: "peer", id, contract, input });
      return true;
    }
    if (host === "editor" && type === "keep") {
      const contract = readDelegation(request.contract);
      for (const [handle, existing] of saved) {
        if (sameReference(existing.contract.authority, contract.authority)) return result({ handle });
      }
      if (saved.size >= 64) return result({ error: "recovery_capacity" });
      const handle = crypto.randomUUID();
      saved.set(handle, { contract, origin: request.origin ? readDelegation(request.origin) : contract });
      return result({ handle });
    }
    if (host === "editor" && type === "recall") return result(saved.get(request) ?? {});
    if (host === "editor" && type === "forget") return result(saved.delete(request));
    if (host === "editor" && type === "recover") {
      const contract = saved.get(request)?.contract;
      if (!contract) return result({ status: "rejected", error: "not_found", possiblePartialEffects: false });
      send({ type: "peer", id, contract });
      return true;
    }
    return false;
  };
}
