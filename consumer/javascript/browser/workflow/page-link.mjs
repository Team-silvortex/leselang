// The trusted offline launcher embeds each page in its own opaque-origin iframe.
// Only the initial ready message uses the window. Subsequent calls stay on the
// port created by that document, including when its WindowProxy is reused.
import { collectLog, deliverLog, logRequest } from "../../agent/remote-log.mjs";

const protocol = "lese-workflow-page-v1";
const deadlineMs = 20_000;
const catalogLimit = 256 * 1024;
const runLimit = 128 * 1024;
const encoder = new TextEncoder();
const clock = () => performance.timeOrigin + performance.now();

function boundedText(value, limit) {
  if (typeof value !== "string" || value.length > limit || encoder.encode(value).length > limit) {
    throw new Error("page_link_message_size");
  }
  return value;
}

function validPair(page, key) {
  return typeof page === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(page)
    && typeof key === "string" && /^[a-zA-Z0-9_-]{16,64}$/.test(key);
}

// A document owns its host and its end of the RPC channel. The embedding
// frame and the explicitly granted tab use different introduction protocols.
export function servePagePort(host, port, onClose = () => {}, { runtimeLogs = false } = {}) {
  const owner = window;
  let closed = false;
  let active;
  let lastId = 0;
  let cancelledId;
  function close(reason = "document_left") {
    if (closed) return;
    closed = true;
    owner.removeEventListener("pagehide", close);
    port.removeEventListener("close", close);
    if (active) {
      clearTimeout(active.timer);
      active.controller.abort();
    }
    host.close();
    port.postMessage({ kind: "closed", reason: reason === "revoked" ? "revoked" : "document_left" });
    port.close();
    onClose();
  }
  port.onmessageerror = close;
  port.addEventListener("close", close, { once: true });
  port.onmessage = async ({ data, ports }) => {
    if (closed) return;
    if (data?.kind === "close") return close();
    if (data?.kind === "discard") {
      if (!active && typeof data.id === "string") host.discardHandoff?.(data.id);
      return;
    }
    if (data?.kind === "cancel") {
      if (active && active.id === data.id) active.controller.abort();
      // A delayed delivery can follow its cancellation. Only one RPC is
      // outstanding, so no history of past or future calls is necessary.
      else if (!active && data.id === lastId + 1) cancelledId = data.id;
      return;
    }
    if (data?.kind !== "call" || active || data.id !== lastId + 1 || !Number.isSafeInteger(data.id)) return close();
    const id = ++lastId;
    const controller = new AbortController();
    const deadline = Math.min(data.deadline, clock() + deadlineMs);
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - clock()));
    active = { id, controller, timer };
    let capture;
    try {
      if (cancelledId === id) throw new Error("page_link_cancelled");
      if (!Number.isFinite(deadline) || clock() >= deadline) throw new Error("page_link_timeout");
      let value;
      switch (data.method) {
        case "describe":
          value = boundedText(await host.describe(controller.signal), catalogLimit);
          break;
        case "reserve":
          if (!host.reserveHandoff || ports.length !== 1) throw new Error("invalid_handoff_port");
          value = host.reserveHandoff(data.handoff, ports[0]);
          break;
        case "execute": {
          const plan = JSON.parse(boundedText(data.plan, runLimit));
          if (runtimeLogs === true && !host.executeHandoff && data.log) capture = collectLog(data.log);
          // The document chooses the admission path. Omitting the envelope
          // cannot fall back to a plain execute on a handoff-only grant.
          value = boundedText(await (host.executeHandoff
            ? host.executeHandoff(plan, controller.signal, data.handoff, ports)
            : host.execute(plan, controller.signal, capture?.log)), runLimit);
          break;
        }
        case "verify":
          value = await host.verifyDetailed(boundedText(data.report, runLimit),
            JSON.parse(boundedText(data.plan, runLimit)), controller.signal);
          break;
        default:
          throw new Error("invalid_page_method");
      }
      controller.signal.throwIfAborted();
      if (clock() >= deadline) throw new Error("page_link_timeout");
      if (!closed) port.postMessage({ kind: "result", id, value, ...(capture && { lines: capture.lines }) });
    } catch (error) {
      for (const peer of ports) peer.close();
      if (!closed) port.postMessage({ kind: "error", id, ...(capture && { lines: capture.lines }),
        message: String(error?.message ?? "page_host_failed").slice(0, 512) });
    } finally {
      clearTimeout(timer);
      active = undefined;
    }
  };
  owner.addEventListener("pagehide", close, { once: true });
  return close;
}

export function exposePage(host, page, key, options) {
  const owner = window;
  if (owner.parent === owner || !validPair(page, key)) throw new Error("invalid_workflow_page");
  const { port1, port2 } = new MessageChannel();
  const close = servePagePort(host, port1, () => owner.removeEventListener("load", ready), options);
  function ready() {
    owner.parent.postMessage({ protocol, page, key }, "*", [port2]);
  }
  // A later frame load retires the parent's proxy. Wait for this document's
  // initial load before posting ready so initial navigation is not a reload.
  if (document.readyState === "complete") ready();
  else owner.addEventListener("load", ready, { once: true });
  return close;
}

export function createPageProxy(port, isLive, onRetired = () => {}) {
  let serial = 0;
  let pending;
  let completedSignal;
  let closed = false;
  function close(reason = new Error("page_link_closed")) {
    if (closed) return;
    closed = true;
    completedSignal = undefined;
    port.removeEventListener("close", retired);
    port.postMessage({ kind: "close" });
    port.close();
    pending?.reject(reason);
    onRetired(reason);
  }
  function retired() { close(); }
  port.onmessageerror = retired;
  port.addEventListener("close", retired, { once: true });
  port.onmessage = ({ data }) => {
    if (data?.kind === "closed") return close(new Error(data.reason === "revoked" ? "revoked" : "document_left"));
    if (!pending || pending.id !== data?.id) return;
    if (clock() >= pending.deadline) return close(new Error("page_link_timeout"));
    if (pending.log && (data.kind === "result" || data.kind === "error")) deliverLog(pending.log, data.lines);
    if (data.kind === "result") pending.resolve(data.value);
    else if (data.kind === "error") pending.reject(new Error(String(data.message).slice(0, 512)));
    else retired();
  };

  async function call(method, plan, report, signal, { handoff, peer, log } = {}) {
    signal.throwIfAborted();
    if (closed || !isLive() || serial === Number.MAX_SAFE_INTEGER) throw new Error("page_link_closed");
    if (pending) throw new Error("page_link_busy");
    // The page has a separate AbortSignal for each RPC. Bind its one-shot
    // verification to the original caller's execution as well as the read.
    const execution = method === "verify" ? completedSignal : undefined;
    completedSignal = undefined;
    if (method === "verify" && !execution) return { verified: false, diagnostic: { code: "completion_unavailable" } };
    if (execution?.aborted) return { verified: false, diagnostic: { code: "verification_interrupted" } };
    const lifetime = execution && execution !== signal ? AbortSignal.any([execution, signal]) : signal;
    const id = ++serial;
    const deadline = clock() + deadlineMs;
    const cancel = () => port.postMessage({ kind: "cancel", id });
    // Keep this slot until the child actually settles or the port is retired.
    const timer = setTimeout(() => close(new Error("page_link_timeout")), deadlineMs);
    try {
      const result = new Promise((resolve, reject) => { pending = { id, deadline, resolve, reject, log }; });
      lifetime.addEventListener("abort", cancel, { once: true });
      const packet = { kind: "call", id, method, deadline, plan, report };
      if (log) packet.log = logRequest(log);
      if (handoff !== undefined) packet.handoff = handoff;
      port.postMessage(packet, peer ? [peer] : []);
      let value;
      try { value = await result; }
      catch (error) { if (!execution?.aborted || closed) throw error; }
      signal.throwIfAborted();
      if (closed || !isLive()) throw new Error("page_link_closed");
      if (clock() >= deadline) throw new Error("page_link_timeout");
      if (execution?.aborted) return { verified: false, diagnostic: { code: "verification_interrupted" } };
      if (method === "execute") completedSignal = signal;
      return value;
    } finally {
      clearTimeout(timer);
      lifetime.removeEventListener("abort", cancel);
      pending = undefined;
    }
  }
  const planText = (plan) => boundedText(JSON.stringify(plan), runLimit);
  const verifyDetailed = (report, plan, signal) =>
    call("verify", planText(plan), boundedText(report, runLimit), signal);
  return Object.freeze({
    executionReports: "v1",
    describe: (signal) => call("describe", undefined, undefined, signal),
    execute: (plan, signal, log) => call("execute", planText(plan), undefined, signal, { log }),
    reserveHandoff: (visit, peer, signal) => call("reserve", undefined, undefined, signal, { handoff: visit, peer }),
    discardHandoff(id) { if (!closed) port.postMessage({ kind: "discard", id }); },
    executeHandoff: (plan, signal, handoff, peer) => call("execute", planText(plan), undefined, signal, { handoff, peer }),
    verifyDetailed,
    verify: async (report, plan, signal) => (await verifyDetailed(report, plan, signal)).verified === true,
    close: retired,
  });
}

export function connectPage(frame, page, key, { onRetired = () => {}, signal, bindPort = createPageProxy } = {}) {
  if (!frame.contentWindow || !validPair(page, key)) throw new Error("invalid_workflow_page");
  const owner = window;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("page_link_ready_timeout"));
    }, deadlineMs);
    function cleanup() {
      clearTimeout(timer);
      owner.removeEventListener("message", ready);
      owner.removeEventListener("pagehide", leave);
      signal?.removeEventListener("abort", leave);
    }
    function leave() {
      cleanup();
      reject(new Error("document_left"));
    }
    function ready(event) {
      if (event.source !== frame.contentWindow || event.origin !== "null" || event.data?.protocol !== protocol
        || event.data.page !== page || event.data.key !== key || event.ports.length !== 1) return;
      cleanup();
      const [port] = event.ports;
      try {
        const endpoint = bindPort(port, () => frame.isConnected, reason => {
          frame.removeEventListener("load", endpoint.close);
          onRetired(reason);
        });
        frame.addEventListener("load", endpoint.close, { once: true });
        resolve(endpoint);
      } catch (error) {
        port.close();
        reject(error);
      }
    }
    if (signal?.aborted) return leave();
    signal?.addEventListener("abort", leave, { once: true });
    owner.addEventListener("message", ready);
    owner.addEventListener("pagehide", leave, { once: true });
  });
}
