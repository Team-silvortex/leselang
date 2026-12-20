import { fork } from "node:child_process";
import { isAbsolute } from "node:path";
import { record } from "./records.mjs";
import { deliverLog, logRequest } from "../remote-log.mjs";
import { delegationControls } from "../delegation/process.mjs";

// The launcher, not the discovering caller, chooses the executable and owns
// diagnostics, approval and termination. One IPC channel belongs to one child.
export async function startApplication(directory, host, { pause = "", intentSlots = 1, jobStore } = {}) {
  if (!Number.isInteger(intentSlots) || intentSlots < 1 || intentSlots > 64) throw new Error("invalid_intent_slots");
  const args = [host, pause, String(intentSlots)];
  let storeMode;
  if (jobStore !== undefined) {
    const { mode, path } = record(jobStore, ["mode", "path"], "invalid_job_store");
    if (host !== "jobs" || !["create", "recover"].includes(mode) || typeof path !== "string" ||
        !isAbsolute(path) || !path.isWellFormed() || path.includes("\0")) throw new Error("invalid_job_store");
    storeMode = mode;
    args.push(mode, path);
  }
  const child = fork(new URL("./child.mjs", import.meta.url), args, {
    execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const ready = Promise.withResolvers(), paused = Promise.withResolvers();
  const workerStopped = Promise.withResolvers();
  const exited = new Promise(resolve => child.once("close", resolve));
  const waiting = new Map();
  let member, serial = 0, closing = false, active;

  function send(message) {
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
      if (child.connected) send({ type: "close" });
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
    waiting.set(id, { ...call, peerRequest, log, deliver });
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
  child.once("exit", () => close());
  child.on("message", message => {
    if (closing) return;
    switch (message.type) {
      case "ready": return ready.resolve(message.manifest);
      case "error": return close(new Error(message.reason));
      case "paused": return paused.resolve(message.state);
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
  });
  const startup = setTimeout(() => close(new Error("participant_start_timeout")), 15000);
  try {
    const manifest = await ready.promise;
    if (closing || manifest.host !== host) throw new Error("wrong_participant");
    member = directory.join(manifest, (request, signal, log, _invoke, caller) => {
      // Different directory objects can share this single-call pipe.
      if (active) return { status: "rejected", error: "busy", possiblePartialEffects: false };
      active = ask("call", { request, signal, log, caller }).finally(() => { active = undefined; });
      return active;
    });
    const preview = host === "editor" ? {
      locateSelection: () => ask("locate", {
        peerRequest: ({ query }) => ({ status: "located", reference: member.agent.resolve(query) }),
      }),
      readSelection: permit => ask("preview", {
        peerRequest: ({ reference }) => member.agent.invoke(reference, "inspect", {}, permit),
      }),
    } : {};
    const jobs = delegationControls(host, member, ask, storeMode, exited);
    return Object.freeze({
      ...member, ...preview, ...jobs, pid: child.pid, exited, close, paused: paused.promise,
      workerStopped: workerStopped.promise,
      snapshot: () => ask("snapshot"),
      async resume() { send({ type: "resume" }); await active; },
    });
  } catch (error) {
    await close();
    throw error;
  } finally { clearTimeout(startup); }
}
