// One application per fork. Only the trusted parent has this private pipe.
// Pause, release and snapshot are owner controls used by the acceptance test.
import { createRegisteredApplication, defineSemanticCatalog } from "@leselang/bridge";
import { createNodeAgentTransport } from "@leselang/bridge/node";
import { worker } from "../worker.mjs";
import { openParticipant } from "./participant.mjs";
import { collectLog } from "../remote-log.mjs";
import { delegationReceiver } from "../delegation/process.mjs";

const [name, pause, intentSlots, storeMode, storePath] = process.argv.slice(2);
let paused = false;
const executable = worker + (process.platform === "win32" ? ".exe" : "");
const send = message => { if (process.connected) process.send(message, error => { if (error) close(); }); };
const state = { edits: 0, saves: 0, title: "", saved: "", receipt: "idle" };
let active, endpoint, delegation, closed = false, release;
const snapshot = () => endpoint.snapshot?.() ?? state;
function field(title, value, editable = false) {
  return { role: "text_field", title, value, enabled: true, editable, clicks: 0 };
}

async function hold(stage, evidence) {
  if (pause !== stage || closed || paused) return;
  paused = true;
  const gate = Promise.withResolvers();
  release = gate.resolve;
  send({ type: "paused", state: evidence ?? snapshot() });
  await gate.promise;
  release = undefined;
}

// A cancelled worker can finish while a GUI callback is still awaiting
// application input. Retain that call until its last mutation has settled.
function track(mutation) {
  return (...args) => {
    const pending = mutation(...args);
    active.pending = pending;
    return pending;
  };
}

function editor() {
  return createRegisteredApplication({
    title: {
      read: () => field("Title", state.title, true),
      setText: track(async (value, context) => {
        await hold("before-edit");
        context.commit(() => {
          state.title = value;
          state.edits++;
          context.changed("title", "save");
        });
      }),
    },
    save: {
      read: () => ({ role: "button", title: "Save", value: state.saved, enabled: true,
        editable: false, clicks: state.saves }),
      click: track(async context => {
        await hold("before-save");
        context.commit(() => {
          state.saved = state.title;
          state.saves++;
          state.receipt = "confirmed";
          context.changed("save", "receipt");
        });
        await hold("after-save");
      }),
    },
    receipt: { read: () => field("Receipt", state.receipt) },
  });
}

function application() {
  switch (name) {
    case "catalog": return createRegisteredApplication({ selection: { read: () => field("Selection", "document-7") } });
    case "service": return createRegisteredApplication({ status: { read: () => field("Status", "ready") } });
    case "editor": return editor();
    default: throw new Error("unknown_application");
  }
}

function close() {
  if (closed) return;
  closed = true;
  active?.controller.abort();
  release?.();
  endpoint?.close();
  if (process.connected) process.disconnect();
}

// An editor can preview another application's selection on its own pipe.
// Cache only the exact address returned by an explicit lookup.
let preview, source;
function requestSelection({ type, id }) {
  const reject = error => send({ type: "result", id, outcome: { status: "rejected", possiblePartialEffects: false, error } });
  if (preview) return reject("busy");
  if (type === "preview" && !source) return reject("not_found");
  preview = { type, id };
  if (type === "locate") {
    source = undefined;
    send({ type: "peer", id, query: { host: "catalog", object: "selection", task: "inspect" } });
  } else send({ type: "peer", id, reference: source });
}

process.once("disconnect", close);
process.once("SIGTERM", close);
process.on("message", async message => {
  if (message.type === "close") return close();
  if (!endpoint || closed) return;
  if (delegation(message)) return;
  if (name === "editor" && ["locate", "preview"].includes(message.type)) return requestSelection(message);
  if (message.type === "peerResult") {
    if (preview?.id === message.id) {
      if (preview.type === "locate" && message.outcome.status === "located") source = message.outcome.reference;
      preview = undefined;
    } else if (name === "editor") {
      await hold("before-recovery-delivery", { status: message.outcome.status,
        hasObservation: Object.hasOwn(message.outcome, "observation") });
    }
    return send({ type: "result", id: message.id, outcome: message.outcome });
  }
  if (message.type === "snapshot") return send({ type: "snapshot", id: message.id, state: snapshot() });
  if (message.type === "resume") return release?.();
  if (message.type === "cancel") {
    if (active?.id === message.id) active.controller.abort();
    return;
  }
  if (message.type !== "call" || active) return close();
  const controller = new AbortController();
  active = { id: message.id, controller };
  const capture = collectLog(message.log);
  let outcome;
  try {
    outcome = await endpoint.execute(message.request, controller.signal, capture?.log, message.caller);
  } catch {
    outcome = { status: "failed", possiblePartialEffects: true, error: "unconfirmed" };
  } finally {
    if (release && controller.signal.aborted) send({ type: "workerStopped", id: message.id });
    await active.pending?.catch(() => {});
    active = undefined;
  }
  send({ type: "result", id: message.id, outcome, lines: capture?.lines });
});

try {
  if (name === "jobs") {
    const { openJobAuthority } = await import("../delegation/jobs.mjs");
    const store = storeMode && (await import("../delegation/store.mjs")).openJobStore(storePath, storeMode);
    endpoint = openJobAuthority(hold, Number(intentSlots), store);
  } else endpoint = await openParticipant(name, application(), semantics => createNodeAgentTransport({
    executable, catalog: base => defineSemanticCatalog(base, semantics), executionReports: "v1",
  }));
  delegation = delegationReceiver(name, endpoint, send);
  if (closed) endpoint.close();
  else send({ type: "ready", manifest: endpoint.manifest });
} catch (error) {
  send({ type: "error", reason: error.message });
  close();
}
