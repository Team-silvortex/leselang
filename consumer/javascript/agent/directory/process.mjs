import { fork } from "node:child_process";
import { isAbsolute } from "node:path";
import { identifier, record } from "./records.mjs";
import { currentAccount, onAccountRetired, retiredRead } from "./accounts.mjs";
import { deliverLog, logRequest } from "../remote-log.mjs";
import { delegationControls, jobOperations } from "../delegation/process.mjs";
import { startNativeParticipant } from "../delegation/native-pipe.mjs";

// The launcher, not the discovering caller, chooses the executable and owns
// diagnostics, approval and termination. One IPC channel belongs to one child.
export async function startApplication(directory, host, {
  pause = "", intentSlots = 1, jobStore, recoverySubject, accountPairing, executor = "node", outboundOnly = false,
} = {}) {
  if (!Number.isInteger(intentSlots) || intentSlots < 1 || intentSlots > 64) throw new Error("invalid_intent_slots");
  if (typeof outboundOnly !== "boolean" || (outboundOnly && !["catalog", "editor"].includes(host)))
    throw new Error("invalid_participant_mode");
  const nativeCatalog = executor === "rust" && host === "catalog" && !outboundOnly;
  const nativeJobs = executor === "rust" && host === "jobs" && jobStore !== undefined;
  if (executor !== "node" && !nativeCatalog && !nativeJobs) throw new Error("invalid_executor");
  if (accountPairing !== undefined) {
    if (host !== "editor" || recoverySubject !== undefined) throw new Error("invalid_account_pairing");
    currentAccount(accountPairing);
  }
  if (recoverySubject !== undefined && (host !== "editor" || !identifier(recoverySubject)))
    throw new Error("invalid_reader_subject");
  const args = [host, pause, String(intentSlots)];
  if (outboundOnly) args.push("--outbound-only");
  let storeMode;
  if (jobStore !== undefined) {
    const { mode, path } = record(jobStore, ["mode", "path"], "invalid_job_store");
    if (host !== "jobs") throw new Error("invalid_job_store");
    if (mode === "memory" && !Object.hasOwn(jobStore, "path")) {
      if (executor === "rust") args.push(mode);
    } else {
      if (!["create", "recover"].includes(mode) || typeof path !== "string" ||
          !isAbsolute(path) || !path.isWellFormed() || path.includes("\0")) throw new Error("invalid_job_store");
      storeMode = mode;
      args.push(mode, path);
    }
  }
  const native = executor === "rust" && startNativeParticipant(args, receive, close);
  const child = native ? native.child : fork(new URL("./child.mjs", import.meta.url), args, {
    execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const ready = Promise.withResolvers(), paused = Promise.withResolvers();
  const workerStopped = Promise.withResolvers();
  const exited = new Promise(resolve => child.once("close", resolve));
  const waiting = new Map();
  let member, serial = 0, closing = false, active;

  function send(message) {
    if (native) return native.send(message);
    if (!child.connected) return close();
    child.send(message, error => { if (error) close(); });
  }
  function close(error = new Error("participant_closed")) {
    if (!closing) {
      closing = true;
      member?.leave();
      ready.reject(error);
      for (const call of waiting.values()) call.reject(error);
      waiting.clear();
      if (native) child.stdin.end();
      else if (child.connected) send({ type: "close" });
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 1500);
      void exited.then(() => clearTimeout(timer));
    }
    return exited;
  }
  function ask(type, { request, signal, peerRequest, log, caller, deliver } = {}) {
    if (closing) throw new Error("participant_closed");
    const id = ++serial;
    const call = Promise.withResolvers();
    const approvals = nativeJobs && type === "call" && jobOperations(member, request);
    waiting.set(id, { ...call, peerRequest, log, deliver, signal, approvals });
    const timer = setTimeout(() => close(new Error("participant_timeout")), 20000);
    const cancel = () => send({ type: "cancel", id });
    signal?.addEventListener("abort", cancel, { once: true });
    send({ type, id, request, caller, ...(log && { log: logRequest(log) }) });
    return call.promise.finally(() => {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(timer);
      waiting.delete(id);
    });
  }
  // One request from a paired application. The pipe supplies caller identity.
  // Its local grant never crosses IPC, even on the return path.
  async function handlePeer(message) {
    const call = waiting.get(message.id);
    const request = call?.peerRequest;
    if (!request) return close();
    call.peerRequest = undefined;
    let outcome;
    try { outcome = await request(message); }
    catch (error) {
      outcome = { status: "rejected", possiblePartialEffects: false, error: error.message };
    }
    if (!closing) send({ type: "peerResult", id: message.id, outcome: call.deliver ? call.deliver(outcome) : outcome });
  }
  child.once("error", close);
  child.once("disconnect", () => close());
  // The native authority may exit before its startup error reaches stdout.
  // Drain only that diagnostic until EOF or the existing startup deadline.
  // A joined participant must retire immediately, even with buffered replies.
  let drainingStartup = false;
  child.once("exit", () => {
    if (native && !member) drainingStartup = true;
    else close();
  });
  if (!native) child.on("message", receive);
  function receive(message) {
    if (closing) return;
    if (drainingStartup && message.type !== "error") return close();
    switch (message.type) {
      case "ready":
        if ((message.executor ?? "node") !== executor) return close(new Error("wrong_participant"));
        if (outboundOnly && (message.outbound !== host || message.manifest !== undefined))
          return close(new Error("wrong_participant"));
        return ready.resolve(message.manifest);
      case "error": return close(new Error(message.reason));
      case "paused": return paused.resolve(message.state);
      case "authorize": {
        const call = waiting.get(message.id);
        if (!native || !call?.approvals || call.approvals.shift() !== message.operation)
          return close(new Error("invalid_job_request"));
        return send({ type: "approval", id: message.id, operation: message.operation,
          allowed: call.signal?.aborted === false });
      }
      case "workerStopped": return workerStopped.resolve();
      case "peer": return handlePeer(message);
      case "snapshot": return waiting.get(message.id)?.resolve(message.state);
      case "result": {
        const call = waiting.get(message.id);
        if (call?.log) deliverLog(call.log, message.lines);
        if (call) call.resolve(call.deliver ? call.deliver(message.outcome) : message.outcome);
        return;
      }
    }
  }
  const startup = setTimeout(() => close(new Error("participant_start_timeout")), 15000);
  try {
    const manifest = await ready.promise;
    if (drainingStartup) throw new Error("participant_closed");
    if (closing || (!outboundOnly && manifest?.host !== host)) throw new Error("wrong_participant");
    let changing = false;
    member = outboundOnly ? directory.connect({ accountPairing }) : directory.join(manifest, (request, signal, log, _invoke, caller) => {
      // Different directory objects can share this single-call pipe.
      if (active || changing) return { status: "rejected", error: "busy", possiblePartialEffects: false };
      active = ask("call", { request, signal, log, caller }).finally(() => { active = undefined; });
      return active;
    }, { accountPairing });
    function previewRequest(type, peerRequest) {
      if (!accountPairing) return ask(type, { peerRequest });
      const account = currentAccount(accountPairing);
      if (!account) return Promise.resolve({ status: "rejected", error: "account_required", possiblePartialEffects: false });
      return ask(type, {
        peerRequest: message => account.signal.aborted ? retiredRead : peerRequest(message),
        deliver: outcome => account.signal.aborted ? retiredRead : outcome,
      });
    }
    const preview = !outboundOnly && host === "editor" ? {
      locateSelection: () => previewRequest("locate", ({ query }) =>
        ({ status: "located", reference: member.agent.resolve(query) })),
      readSelection: permit => previewRequest("preview", ({ reference }) =>
        member.agent.invoke(reference, "inspect", {}, permit)),
    } : {};
    // Only the owner can change the selection. Retire the previous revision
    // synchronously, including while a dependent browser write is in flight.
    async function select(selected) {
      if (changing || !["A", "B"].includes(selected)) throw new Error("invalid_selection");
      changing = true;
      try {
        const reference = member.changed("selection");
        const state = await ask("select", { request: selected });
        if (state?.revision !== reference.revision || state.selected !== selected) throw new Error("selection_mismatch");
        return reference;
      } catch (error) { close(); throw error; }
      finally { changing = false; }
    }
    const controls = nativeCatalog ? { select }
      : delegationControls(host, member, ask, storeMode, exited, recoverySubject, accountPairing);
    if (accountPairing) {
      const detach = onAccountRetired(accountPairing, () => {
        if (!closing) send({ type: "accountChanged" });
      });
      void exited.then(detach);
    }
    return Object.freeze({
      ...member, ...preview, ...controls, ...((host === "jobs" || nativeCatalog) && { executor }),
      pid: child.pid, exited, close, paused: paused.promise,
      ...(!outboundOnly && { workerStopped: workerStopped.promise, snapshot: () => ask("snapshot") }),
      async resume() { send({ type: "resume" }); await active; },
    });
  } catch (error) {
    await close();
    throw error;
  } finally { clearTimeout(startup); }
}
