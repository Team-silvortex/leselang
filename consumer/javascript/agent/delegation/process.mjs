import { readObjectReference } from "@leselang/bridge";
import { currentAccount, retiredRead } from "../directory/accounts.mjs";
import { argumentText, identifier, record } from "../directory/records.mjs";
import { checkBinding, currentEntry, readDelegation, readRestart, sameReference, sameSubject, validRecoveryProof } from "./contract.mjs";

// Pin B's acknowledgement and D's login lifetime to the same canonical
// directory object. No job state, transport, grants or receipt are cached.
const accepted = new WeakMap();
// Only a freshly paired recovery process can inspect its own stored record.
// The original process and its permit table are never consulted on restart.
const recoveryPorts = new WeakMap();
// Removing a directory entry can precede physical shutdown. Keep just the
// launched process identity until its pipes have actually closed.
const running = new Set();
// Only the pairing owner supplies an authenticated subject. Never look up a
// successor by its application name or a field supplied in a query.
const readers = new WeakMap();
const invalidArguments = Object.freeze({ status: "rejected", error: "invalid_arguments", possiblePartialEffects: false });

function accept(reference, contract, login) {
  accepted.set(reference, { contract, signal: login?.signal });
}

function checkRoute(reference, reader) {
  const route = accepted.get(reference);
  const paired = readers.get(reader);
  if (!route?.signal && !paired?.accountPairing) return;
  if (!route?.signal || route.signal.aborted || route.signal !== paired?.current()?.signal ||
      route.contract.recovery.reader !== paired.instance) throw new Error("restart_not_eligible");
}

// The owner derives the possible read sequence from B's accepted record.
// The last observe is only needed if lookup found a receipt.
export function jobOperations(member, request) {
  if (request.task === "submit") return ["jobs.submit"];
  const { reference } = currentEntry(member.agent, request.reference);
  const goal = accepted.get(reference)?.contract.recovery.proof?.goal;
  return goal ? ["jobs.lookup", "jobs.goal", "jobs.observe"] : ["jobs.lookup", "jobs.observe"];
}

// The document result and number of Effects belong to this application.
// D gets its expected edition from the reservation, never the live edition.
function validJobEvidence(contract, outcome) {
  try {
    const report = record(outcome, ["status", "possiblePartialEffects", "effects", "observation", "proof"]);
    if (report.status !== "verified" || report.possiblePartialEffects !== false) return false;
    const { goal } = contract.recovery.proof;
    const { status, receipt, result } = record(report.observation, ["status", "receipt", "result"]);
    if (status === "unknown") {
      if (receipt !== null || result !== null) return false;
    } else if (!identifier(receipt)) return false;
    else if (status === "succeeded") {
      if (!argumentText(result) || (goal && result !== "validated-" + goal.postcondition)) return false;
    } else if (status !== "failed" || result !== null) return false;
    return report.effects === 1 + Number(Boolean(goal)) + Number(receipt !== null)
      && validRecoveryProof(contract, status, report.proof);
  } catch { return false; }
}

function match(member, value, submit) {
  const copy = readDelegation(value);
  const { reference } = currentEntry(member.agent, copy.authority);
  const bound = accepted.get(reference)?.contract;
  if (!bound || bound.caller !== copy.caller || bound.submit_task !== copy.submit_task ||
      bound.recovery.reader !== copy.recovery.reader || bound.recovery.task !== copy.recovery.task ||
      bound.schema_version !== copy.schema_version ||
      (bound.recovery.proof && JSON.stringify(bound.recovery.proof) !== JSON.stringify(copy.recovery.proof)) ||
      member.instance !== (submit ? bound.caller : bound.recovery.reader)) throw new Error("delegation_mismatch");
  if (!submit) checkRoute(reference, member.agent);
  return bound;
}

// A restart assignment only establishes a new route. The directory still
// checks a separate grant on every query.
function recoveryControls(member, ask) {
  const { entries } = member.agent.discover({ instance: member.instance }, 64);
  for (const entry of entries) recoveryPorts.set(entry.reference, ask);
  const assigning = new Set();
  return {
    async assignRecovery(value, destination, reader) {
      const record = readRestart(value);
      const { origin } = record;
      const paired = readers.get(reader);
      const login = paired?.current();
      function checkReader() {
        if (!login || login !== paired.current() || !sameSubject(login.subject, record.reader_subject) ||
            !member.isPaired(paired.instance))
          throw new Error("restart_not_eligible");
      }
      checkReader();
      const { reference } = currentEntry(member.agent, readObjectReference(destination));
      if (reference.instance !== member.instance || origin.authority.host !== reference.host ||
          origin.authority.object !== reference.object) throw new Error("evidence_mismatch");
      const contract = readDelegation({ ...origin, authority: reference,
        recovery: { ...origin.recovery, reader: paired.instance } });
      if (assigning.has(reference)) throw new Error("busy");
      assigning.add(reference);
      try {
        // Reserve D's bounded local slot before B can admit a query.
        return await paired.remember(contract, origin, async () => {
          currentEntry(member.agent, reference);
          checkReader();
          const restored = await ask("restore", {
            request: { record, reference, reader: paired.instance, subject: login.subject },
          });
          if (restored.status !== "bound") throw new Error(restored.error);
          currentEntry(member.agent, reference);
          checkReader();
          accept(reference, contract, login);
        });
      } finally { assigning.delete(reference); }
    },
  };
}

// These controls belong to the pairing owner. Only the pinned peer request
// travels on the application pipe. A grant stays in the launcher's closure.
export function delegationControls(host, member, ask, storeMode, exited, subject, accountPairing) {
  if (storeMode) {
    const { instance } = member;
    running.add(instance);
    void exited.then(() => running.delete(instance));
  }
  async function call(type, request, permit) {
    const submit = type === "delegate";
    const account = accountPairing && currentAccount(accountPairing);
    let lifetime, bound;
    const route = {
      request,
      peerRequest({ contract, input }) {
        if (account?.signal.aborted) return retiredRead;
        bound = match(member, contract, submit);
        const task = submit ? bound.submit_task : bound.recovery.task;
        lifetime = member.agent.approvalSignal(bound.authority, task, permit);
        return member.agent.invoke(bound.authority, task, submit ? { value: input } : {}, permit);
      },
      // The directory verifies B's reply. The two remaining pipe boundaries
      // still depend on the original grant, even if a fresh grant exists.
      deliver(outcome) {
        if (account?.signal.aborted) return retiredRead;
        if (outcome.status === "verified" && lifetime?.aborted)
          return { status: "cancelled", error: lifetime.reason, possiblePartialEffects: submit };
        if (!submit && bound?.recovery.proof && (outcome.status === "verified" || outcome.observation || outcome.proof)
            && !validJobEvidence(bound, outcome))
          return { status: "rejected", error: "evidence_mismatch", possiblePartialEffects: false };
        return outcome;
      },
    };
    try {
      if (!account) return await ask(type, route);
      // Let the private exchange finish on its own request ID. Logical
      // retirement must neither wait for it nor free the executor's slot.
      const retired = Promise.withResolvers();
      const stop = () => retired.resolve(retiredRead);
      account.signal.addEventListener("abort", stop, { once: true });
      try {
        const result = await Promise.race([ask(type, route), retired.promise]);
        return account.signal.aborted ? retiredRead : result;
      } finally { account.signal.removeEventListener("abort", stop); }
    }
    catch (error) {
      if (account?.signal.aborted) return retiredRead;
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
  async function remember(contract, origin, confirm) {
    const login = accountPairing && currentAccount(accountPairing);
    const reply = await ask("keep", { request: { contract, origin } });
    if (!reply.handle) throw new Error(reply.error);
    try {
      if (confirm) await confirm();
      // The IPC acknowledgement can outlive the login that requested it.
      if (login?.signal.aborted) throw new Error("restart_not_eligible");
      return reply.handle;
    } catch (error) {
      if (reply.created) await ask("forget", { request: reply.handle });
      throw error;
    }
  }
  if (subject || accountPairing) {
    const fixed = subject && Object.freeze({ subject });
    const current = () => fixed ?? currentAccount(accountPairing);
    readers.set(member.agent, { instance: member.instance, current, remember, accountPairing });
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
      accept(reference, contract);
      return remember(contract, origin);
    },
    async recover(handle, permit) {
      return identifier(handle) ? call("recover", handle, permit) : invalidArguments;
    },
    async forgetRecovery(handle) {
      return identifier(handle) && ask("forget", { request: handle });
    },
  };
  function grant(value, task, recipient) {
    if (task !== "recover") return member.grant(value, task, recipient);
    const { reference } = currentEntry(member.agent, readObjectReference(value));
    checkRoute(reference, recipient);
    return member.grant(reference, task, recipient);
  }
  if (host === "jobs" && storeMode === "recover") return { grant, ...recoveryControls(member, ask) };
  async function bind(contract, evidence, login) {
    const reply = await ask("bind", { request: evidence });
    if (reply.status !== "bound") throw new Error(reply.error);
    accept(contract.authority, contract, login);
    return evidence;
  }
  if (host === "jobs") return {
    grant,
    async bindDelegation(value) {
      const contract = checkBinding(member, value);
      return bind(contract, contract);
    },
    async bindForRestart(value, reader) {
      const contract = checkBinding(member, value);
      const paired = readers.get(reader);
      const login = paired?.current();
      if (storeMode !== "create" || !login || paired.instance !== contract.recovery.reader)
        throw new Error("restart_not_eligible");
      return bind(contract, readRestart({ profile: "lese.restart", schema_version: login.signal ? 3 : contract.schema_version,
        origin: contract, reader_subject: login.subject }), login);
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
export function delegationReceiver(host, endpoint, send, hold) {
  const saved = new Map(), pending = new Map();
  async function deliver(id, slot) {
    await hold("before-recovery-delivery", { status: slot.outcome.status,
      hasObservation: Object.hasOwn(slot.outcome, "observation") });
    pending.delete(id);
    send({ type: "result", id, outcome: slot.outcome });
  }
  return ({ type, id, request, outcome }) => {
    function result(outcome) { send({ type: "result", id, outcome }); return true; }
    if (host === "jobs" && type === "bind") return result(endpoint.bind(request));
    if (host === "jobs" && type === "restore") return result(endpoint.restore(request));
    if (host === "jobs" && type === "finish") return result(endpoint.finish(request));
    if (host === "editor" && type === "accountChanged") {
      saved.clear();
      // Discard buffered data immediately and drain outstanding IDs without
      // ever attaching the previous login's reply to the next one.
      for (const slot of pending.values()) slot.outcome = retiredRead;
      return true;
    }
    if (host === "editor" && type === "peerResult" && pending.has(id)) {
      const slot = pending.get(id);
      slot.outcome ??= outcome;
      void deliver(id, slot);
      return true;
    }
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
      return result({ handle, created: true });
    }
    if (host === "editor" && type === "recall") return result(saved.get(request) ?? {});
    if (host === "editor" && type === "forget") return result(saved.delete(request));
    if (host === "editor" && type === "recover") {
      const contract = saved.get(request)?.contract;
      if (!contract) return result({ status: "rejected", error: "not_found", possiblePartialEffects: false });
      pending.set(id, {});
      send({ type: "peer", id, contract });
      return true;
    }
    return false;
  };
}
