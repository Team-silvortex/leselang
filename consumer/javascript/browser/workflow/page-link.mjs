// The trusted offline launcher embeds each page in its own opaque-origin iframe.
// Only the initial ready message uses the window. Subsequent calls stay on the
// port created by that document, including when its WindowProxy is reused.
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

// Called by the child only when the packaged document was explicitly marked
// for embedding. The capability is transferred exactly once to its parent.
export function exposePage(host, page, key) {
  const owner = window;
  if (owner.parent === owner || !validPair(page, key)) throw new Error("invalid_workflow_page");
  const { port1: port, port2 } = new MessageChannel();
  let closed = false;
  let active;
  let lastId = 0;
  function close() {
    if (closed) return;
    closed = true;
    owner.removeEventListener("load", ready);
    owner.removeEventListener("pagehide", close);
    active?.controller.abort();
    host.close();
    port.postMessage({ kind: "closed" });
    port.close();
  }
  port.onmessageerror = close;
  port.onmessage = async ({ data }) => {
    if (closed) return;
    if (data?.kind === "close") return close();
    if (data?.kind === "cancel") {
      if (active && active.id === data.id) active.controller.abort();
      return;
    }
    if (data?.kind !== "call" || active || data.id !== lastId + 1 || !Number.isSafeInteger(data.id)) return close();
    const id = ++lastId;
    const controller = new AbortController();
    active = { id, controller };
    const deadline = Math.min(data.deadline, clock() + deadlineMs);
    const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - clock()));
    try {
      if (!Number.isFinite(deadline) || clock() >= deadline) throw new Error("page_link_timeout");
      let value;
      switch (data.method) {
        case "describe":
          value = boundedText(await host.describe(controller.signal), catalogLimit);
          break;
        case "execute":
          value = boundedText(await host.execute(JSON.parse(boundedText(data.plan, runLimit)), controller.signal), runLimit);
          break;
        case "verify":
          value = await host.verifyDetailed(boundedText(data.report, runLimit),
            JSON.parse(boundedText(data.plan, runLimit)), controller.signal);
          break;
        default:
          throw new Error("invalid_page_method");
      }
      controller.signal.throwIfAborted();
      if (clock() >= deadline) throw new Error("page_link_timeout");
      if (!closed) port.postMessage({ kind: "result", id, value });
    } catch (error) {
      if (!closed) port.postMessage({ kind: "error", id, message: String(error?.message ?? "page_host_failed").slice(0, 512) });
    } finally {
      clearTimeout(timer);
      active = undefined;
    }
  };
  function ready() {
    owner.parent.postMessage({ protocol, page, key }, "*", [port2]);
  }
  // A later frame load retires the parent's proxy. Wait for this document's
  // initial load before posting ready so initial navigation is not a reload.
  if (document.readyState === "complete") ready();
  else owner.addEventListener("load", ready, { once: true });
  owner.addEventListener("pagehide", close, { once: true });
  return close;
}

function pageHost(frame, port) {
  let serial = 0;
  let pending;
  let closed = false;
  function close(reason = new Error("page_link_closed")) {
    if (closed) return;
    closed = true;
    frame.removeEventListener("load", retired);
    port.postMessage({ kind: "close" });
    port.close();
    pending?.reject(reason);
  }
  function retired() { close(); }
  frame.addEventListener("load", retired);
  port.onmessageerror = retired;
  port.onmessage = ({ data }) => {
    if (data?.kind === "closed") return retired();
    if (!pending || pending.id !== data?.id) return;
    if (clock() >= pending.deadline) return close(new Error("page_link_timeout"));
    if (data.kind === "result") pending.resolve(data.value);
    else if (data.kind === "error") pending.reject(new Error(String(data.message).slice(0, 512)));
    else retired();
  };

  async function call(method, plan, report, signal) {
    signal.throwIfAborted();
    if (closed || !frame.isConnected || serial === Number.MAX_SAFE_INTEGER) throw new Error("page_link_closed");
    if (pending) throw new Error("page_link_busy");
    const id = ++serial;
    const deadline = clock() + deadlineMs;
    const cancel = () => port.postMessage({ kind: "cancel", id });
    // Keep this slot until the child actually settles or the port is retired.
    const timer = setTimeout(() => close(new Error("page_link_timeout")), deadlineMs);
    try {
      const result = new Promise((resolve, reject) => { pending = { id, deadline, resolve, reject }; });
      signal.addEventListener("abort", cancel, { once: true });
      port.postMessage({ kind: "call", id, method, deadline, plan, report });
      const value = await result;
      signal.throwIfAborted();
      if (closed || !frame.isConnected) throw new Error("page_link_closed");
      if (clock() >= deadline) throw new Error("page_link_timeout");
      return value;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      pending = undefined;
    }
  }
  const planText = (plan) => boundedText(JSON.stringify(plan), runLimit);
  const verifyDetailed = (report, plan, signal) =>
    call("verify", planText(plan), boundedText(report, runLimit), signal);
  return Object.freeze({
    executionReports: "v1",
    describe: (signal) => call("describe", undefined, undefined, signal),
    execute: (plan, signal) => call("execute", planText(plan), undefined, signal),
    verifyDetailed,
    verify: async (report, plan, signal) => (await verifyDetailed(report, plan, signal)).verified === true,
    close: retired,
  });
}

export function connectPage(frame, page, key) {
  if (!frame.contentWindow || !validPair(page, key)) throw new Error("invalid_workflow_page");
  const owner = window;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      owner.removeEventListener("message", ready);
      reject(new Error("page_link_ready_timeout"));
    }, deadlineMs);
    function ready(event) {
      if (event.source !== frame.contentWindow || event.origin !== "null" || event.data?.protocol !== protocol
        || event.data.page !== page || event.data.key !== key || event.ports.length !== 1) return;
      clearTimeout(timer);
      owner.removeEventListener("message", ready);
      resolve(pageHost(frame, event.ports[0]));
    }
    owner.addEventListener("message", ready);
  });
}
